// A Cat's record: paid work apart from anchors, Book vs chain differences listed, in-kind settlements never priced at a
// negotiated mark, and reputation naming the registration it scores. Synthetic inputs only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {catRecord, IN_KIND, RCPT, stableUnits} from './cat-record.mjs';
import {renderPublicCat} from './public-cat.mjs';
import {SPEND_RULE} from './orbio-budget.mjs';
const A = '0x' + 'a'.repeat(40), B = '0x' + 'b'.repeat(40), W = '0x1479be07e26976fd712db34f7bc1b8ac523f806e', TX = '0x' + '1'.repeat(64);
const rows = [{buyer: A, amount: 3, chainId: 4663, payTx: TX, label: 'audit (A)'}, {buyer: A, amount: 1, chainId: 4663, payTx: TX, label: 'trail (A)'},
  {buyer: B, amount: 0, chainId: 8453, payTx: TX, label: 'JazzCat #1 verdict root: 40 Base verdicts'}];
const income = {payers: [{payer: A, usdg: 4, kind: 'outside'}, {payer: B, usdg: 2, kind: 'outside'}, {payer: W, usdg: 9, kind: 'own'}]};
const title = {transfers: {agent: {erc8004Agent: 26026, reviews: {count: 3}, trust: {rung: 'Earning', source: 'https://api.raeto.cc/v1/trust/26063'}, credit: {score: 1, source: 'https://priors.trade/api/check?agent=26063'}}}};

test('paid work and anchors are counted apart, and Book vs chain differences are listed, not picked', () => {
  const r = catRecord({cat: '1', wallet: W, rows, income, title, inKind: IN_KIND[1]});
  assert.equal(r.paidWork.rows, 2); assert.equal(r.paidWork.usdgReported, 4); assert.equal(r.anchors.rows, 1);
  assert.equal(r.chain.usdg, 6); assert.equal(r.chain.payers, 2); // own wallet never counts as outside
  assert.deepEqual(r.chain.differsFromBook, [{payer: B, bookUsdg: 0, chainUsdg: 2}]);
});

test('a token settlement is shown with its mark and proof but never counted as USD', () => {
  const r = catRecord({cat: '1', wallet: W, rows, income, title, inKind: IN_KIND[1]});
  const flow = r.inKind.find(x => x.amount === '82465956.905561');
  assert.equal(flow.tokenAddress, RCPT); assert.equal(flow.usd, null); assert.equal(flow.mark.usdg, 15.2);
  assert.match(flow.tx, /^0x[0-9a-f]{64}$/); assert.match(flow.via.tx, /^0x[0-9a-f]{64}$/); assert.match(flow.note, /8\.2%/);
  assert(r.inKind.every(x => x.usd === null));
  assert.equal(r.inKind.find(x => x.amount === '10000').tx, null);
});

test('reputation names the registration each source scores', () => {
  const r = catRecord({cat: '1', wallet: W, rows, income, title});
  assert.equal(r.reputation.agent, 26026);
  assert.equal(r.reputation.trust.scoresRegistration, '26063'); assert.equal(r.reputation.credit.scoresRegistration, '26063');
});

test('a failed chain read is named, never filled in', () => {
  const r = catRecord({cat: '2', wallet: W, rows: [], income: {error: 'RPC down'}, title: null});
  assert.deepEqual(r.chain, {error: 'RPC down'}); assert.equal(r.reputation, null); assert.equal(r.paidWork.rows, 0);
});

test('the card splits paid work from anchors and lists in-kind settlements with proof or "proof pending"', () => {
  const html = renderPublicCat({cat: '1', wallet: W, holder: null, balanceAtoms: '1000000', rows, inKind: IN_KIND[1], origin: 'https://fixture.example'});
  assert.match(html, /3 house-recorded rows: 2 paid work, 1 anchors/);
  assert.match(html, /Paid in other tokens/); assert.match(html, /82,465,956\.9\d* RCPT/); assert.match(html, /basescan\.org\/tx\/0x798293fc/);
  assert.match(html, /proof pending/); assert.match(html, /\/cat\/1\/record/);
});

test('the record names Jazz.Bot, and a copy cached before the rename reads the same (only our own labels, on an exact match)', () => {
  const compute = {calls: 1, settled: 1, head: '0x' + 'cd'.repeat(32), receipts: [{n: 1, kind: 'model'}], pending: [], rule: SPEND_RULE};
  const r = catRecord({cat: '1', wallet: W, rows, income, title, inKind: IN_KIND[1], cityJobs: [], compute});
  assert.match(r.compute.source, /^njc_orbio_spend: .*through Jazz\.Bot's Orbio app$/);
  assert.match(r.cityJobs.source, /^jazz\.bot\/api\/jobs\/receipts: /); assert.match(r.inKind[0].note, /Jazz\.Bot's City wallet/);
  const fresh = JSON.stringify(stableUnits(r));
  assert.ok(!/New Jazz City|newjazzcity/.test(fresh), 'no old name in a fresh record');
  const old = s => s.replaceAll('Jazz.Bot', 'New Jazz City').replace(/^jazz\.bot\//, 'newjazzcity.pages.dev/');
  const cached = {...r, compute: {...r.compute, source: old(r.compute.source), rule: old(r.compute.rule)}, cityJobs: {...r.cityJobs, source: old(r.cityJobs.source)},
    inKind: r.inKind.map(x => ({...x, note: old(x.note)})), paidWork: {...r.paidWork, label: 'burn: 10 JAZZ from New Jazz City for receipts #1–#5'}};
  const shown = stableUnits(cached);
  assert.equal(shown.compute.source, r.compute.source); assert.equal(shown.compute.rule, SPEND_RULE);
  assert.equal(shown.cityJobs.source, r.cityJobs.source); assert.equal(shown.inKind[0].note, r.inKind[0].note);
  assert.equal(shown.paidWork.label, 'burn: 10 JAZZ from New Jazz City for receipts #1–#5', 'any other text is left as written');
  assert.equal(cached.compute.source, old(r.compute.source), 'the cached copy itself is not changed');
});

test('compute spent joins the record in order: paid -> settled -> spent, or names that it was not read', () => {
  const compute = {calls: 2, settled: 2, spentUsd: '0.0123', head: '0x' + 'ab'.repeat(32), receipts: [{n: 1, kind: 'model'}, {n: 2, kind: 'tool'}], pending: []};
  const jobs = [{job: 'j1', pay: '1.5', asset: 'USDG'}, {job: 'j2', pay: '2', asset: 'USDG'}];
  const r = catRecord({cat: '1', wallet: W, rows, income, title, cityJobs: jobs, compute});
  assert.equal(r.compute.calls, 2); assert.match(r.compute.source, /njc_orbio_spend/); assert.equal(r.compute.head, compute.head);
  assert.equal(r.flow.order, 'paid -> settled -> spent');
  assert.equal(r.flow.paid.usdg, 4); assert.deepEqual(r.flow.settled.byAsset, {USDG: 3.5}); assert.equal(r.flow.spent.usd, undefined); assert.equal(r.flow.spent.calls, 2);
  const none = catRecord({cat: '2', wallet: W, rows: [], income: {error: 'x'}, title: null});
  assert.deepEqual(none.compute, {error: 'not read'}); assert.equal(none.flow.spent, null); assert.equal(none.flow.settled, null);
  assert.ok(!/earn/i.test(JSON.stringify(r.flow)));
});

test('stableUnits: the record says USDG, USDC or $JAZZ; figures stated only in USD are left out (laptop 11-29)', async () => {
  const cached = {rule: 'USDG at face; a token counts as USD only at what a pool could pay; a negotiated mark is shown, never added.',
    paidWork: {usdgReported: 31.55, byPayer: [{payer: '0x' + 'a'.repeat(40), usdg: 2}]}, chain: {usdg: 5},
    reputation: {trust: {rung: 'Earning', level: 3, payers30d: 4, income30dUsd: 24.51, suggestedLimitUsd: 45, verdict: 'Trusted'}},
    compute: {calls: 90, spentUsd: '10.21', byKind: {model: {calls: 1, usd: '1.08'}, tool: {calls: 89, usd: '9.13'}},
      receipts: [{n: 1, kind: 'tool', maxCost: '0.25', cost: '0.01', charged: '0.01', feeBps: 0, hash: '0x' + 'cd'.repeat(32)}],
      pending: [{n: 2, kind: 'model', maxCost: '0.50', charged: '0.50'}]},
    works: {pieces: [{cost: 'kept outside compute'}]},
    flow: {spent: {usd: '10.21', calls: 90}},
    daily: {rows: [{dayUtc: '2026-11-30', spentByHolder: {computeUsd: 0.12, worksUsdg: 0}}]},
    dues: {source: 'cat_calls_on: the City round\'s dues, Cat Calls ON days at $0.25 a day in $JAZZ sent to JazzFeeFlow and burned.', payments: [{jazz: 2643, usd: 0.25, days: 1}]},
    inKind: [{amount: '82465956.9', token: 'RCPT', usd: null, mark: {usdg: 15.2}, note: 'Not counted as USD: RCPT\'s only pool held about 5.54 USDC on 2026-11-24.'}]};
  const out = stableUnits(cached), text = JSON.stringify(out);
  assert.doesNotMatch(text, /usd"|Usd"|\bUSD\b|\$0\.25|dollar/i, text);
  assert.equal(out.paidWork.usdgReported, 31.55); assert.equal(out.chain.usdg, 5); assert.equal(out.inKind[0].mark.usdg, 15.2);
  assert.deepEqual(out.reputation.trust, {rung: 'Earning', level: 3, payers30d: 4, verdict: 'Trusted'});
  assert.deepEqual(out.compute.byKind, {model: {calls: 1}, tool: {calls: 89}}); assert.equal(out.compute.calls, 90);
  assert.deepEqual(out.compute.receipts, [{n: 1, kind: 'tool', feeBps: 0, hash: '0x' + 'cd'.repeat(32)}]);
  assert.deepEqual(out.compute.pending, [{n: 2, kind: 'model'}]); assert.match(out.compute.amounts, /left out of this copy\. Each row's hash still commits to them, but it cannot be recomputed from this copy/);
  assert.equal(out.works.pieces[0].cost, 'kept outside compute', 'only compute rows lose cost fields');
  assert.deepEqual(out.dues.payments, [{jazz: 2643, days: 1}]); assert.match(out.dues.source, /Cat Calls ON days, paid in \$JAZZ, sent to JazzFeeFlow/);
  assert.match(out.inKind[0].note, /^Not counted in USDG: .*5\.54 USDC/); assert.match(out.rule, /counts in USDG only at what a pool could pay/);
  assert.deepEqual(out.daily.rows[0].spentByHolder, {worksUsdg: 0});
  const fresh = JSON.stringify(stableUnits(catRecord({cat: '1', wallet: W, rows, income, title, inKind: IN_KIND[1],
    compute: {calls: 2, settled: 2, spentUsd: '0.01', head: '0x' + 'ab'.repeat(32), receipts: [], pending: []}})));
  assert.doesNotMatch(fresh, /usd"|Usd"|\bUSD\b|\$\d/i, 'a record built now carries no USD figure or dollar amount');
});

test('joinInflight: a second read of the same Cat joins the one in flight; a new one starts after it settles (Codex f6eca45)', async () => {
  const {joinInflight} = await import('./worker.mjs');
  const map = new Map(); let starts = 0, release;
  const start = () => { starts++; return new Promise(r => { release = r; }); };
  const a = joinInflight(map, '1', start), b = joinInflight(map, '1', start), other = joinInflight(map, '2', () => Promise.resolve('two'));
  assert.equal(starts, 1); assert.equal(a.joined, false); assert.equal(b.joined, true); assert.equal(a.p, b.p); assert.equal(other.joined, false);
  release('done'); assert.equal(await b.p, 'done'); await new Promise(r => setTimeout(r, 0));
  assert.equal(map.has('1'), false, 'cleared once settled');
  const failing = joinInflight(map, '3', () => Promise.reject(Error('rpc'))); await failing.p.catch(() => {}); await new Promise(r => setTimeout(r, 0));
  assert.equal(map.has('3'), false, 'a failed read clears too');
  joinInflight(map, '1', start); assert.equal(starts, 2);
});

test('joinInflight: an entry past maxAgeMs (a stalled read that never settles) is replaced by a fresh read (Codex dbfa7e1)', async () => {
  const {joinInflight} = await import('./worker.mjs');
  const map = new Map(); let t = 0, starts = 0; const now = () => t;
  const never = () => { starts++; return new Promise(() => {}); };
  const a = joinInflight(map, '1', never, p => p, {now});
  t = 29999; const b = joinInflight(map, '1', never, p => p, {now}); assert.equal(b.joined, true); assert.equal(starts, 1);
  t = 30000; const c = joinInflight(map, '1', never, p => p, {now}); assert.equal(c.joined, false); assert.equal(starts, 2); assert.notEqual(c.p, a.p);
  t = 30001; assert.equal(joinInflight(map, '1', never, p => p, {now}).p, c.p, 'later callers join the fresh read');
});

test('a job audit appears on the Cat record before the job is paid', () => {
  const audit = {job: 'job-1', resultHash: 'hash-1', acceptance: 'Private acceptance criteria.',
    winner: {wallet: 'auditor-wallet', verdict: 'fail', reasons: 'Auditor text.', reasonsHash: 'reasons-hash', payoutTx: null, signature: 'proof'}};
  const r = catRecord({cat: '1', wallet: 'cat-wallet', rows: [], income: null, title: null, cityJobs: [], jobAudits: [audit]});
  const item = stableUnits(r).cityJobAudits.audits[0];
  assert.equal(item.receipt, 'https://jazz.bot/api/jobs/job-1/audit');
  assert.equal(item.winner.reasonsHash, 'reasons-hash');
  assert.equal(item.winner.verdict, 'fail');
  assert.equal(item.acceptance, undefined);
  assert.equal(item.winner.reasons, undefined);
  assert.equal(item.winner.signature, undefined);
  assert.equal(r.cityJobs.released, 0);
});

test('mint jobs (City 20): the Cat\'s settled part shows as job pay, 1.60 USDG a wallet; left out when not read, an error when the read failed', () => {
  const mintJobs = {kind: 'job pay', rule: 'Hire a Cat to mint: 1.60 USDG a wallet minted, paid into this Cat\'s own wallet when the mints are sent (the other 0.40 goes to JazzFeeFlow)',
    jobs: 1, wallets: 3, usdg: '4.80', payments: [{job: 'ab'.repeat(16), nft: '0x' + 'aa'.repeat(20), pay: '4.80 USDG', wallets: 3, tx: TX, at: '2026-12-05T00:00:00.000Z'}]};
  const r = catRecord({cat: '7', wallet: W, rows: [], income: {payers: []}, title: null, mintJobs});
  assert.equal(r.mintJobs.kind, 'job pay'); assert.equal(r.mintJobs.usdg, '4.80'); assert.equal(r.mintJobs.wallets, 3); assert.match(r.mintJobs.source, /^njc_mint_pay: mint jobs this Cat was hired for/);
  assert.equal(r.mintJobs.payments[0].tx, TX);
  assert.equal('mintJobs' in catRecord({cat: '7', wallet: W, rows: [], income: {payers: []}, title: null}), false, 'not read: left out, as before');
  assert.deepEqual(catRecord({cat: '7', wallet: W, rows: [], income: {payers: []}, title: null, mintJobs: null}).mintJobs, {error: 'not read'});
});
