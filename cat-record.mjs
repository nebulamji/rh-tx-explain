// A JazzCat's record in one read (audit 2026-11-25, ops/companyos/AUDIT-2026-11-25-CAT-RECORD.md): what the Cat was paid
// for, joined by what each payment was for, never by which wallet it landed in. A holder with several Cats can share one
// payout account, and a house-held Cat's sales settle to the City wallet, so a wallet read alone cannot split income
// per Cat. Sources, each kept apart and named:
//   book:       the Book's rows for this Cat; paid work and zero-amount anchors (verdict roots, checkups) are counted apart
//   chain:      USDG into the Cat's own Robinhood Chain wallet over 30 days, by payer (income.mjs), for comparison
//   inKind:     house-recorded settlements paid in a token other than USDG, each with its chain, amount and proof
//   tokenPaid:  reads paid in $FLOW or $RCPT that name this Cat (token_payments)
//   reputation: from the Cat's title, each naming the registration it scores
//   walletActions: what the Cat did from its own wallet (qHooks trades, approvals, payments): house-recorded hashes, each
//               re-verified on chain at read (wallet-actions.mjs)
//   compute:    every Orbio call the Cat made on its holder's balance (orbio-budget.mjs spendLedger), in order, hashed
//               into one head; with paid work and released City Jobs it reads paid -> settled -> spent
//   works:      every piece the Cat made on Texel (texel.mjs worksLedger): paid by its holder, fingerprinted, checked on
//               chain and proven (texel-proof/1), in order, hashed into one head
//   dues:       the City round's dues (city-dues.mjs): Cat Calls ON days paid in $JAZZ to JazzFeeFlow, burned
//   mintJobs:   job pay from mint jobs the Cat was hired for (mint-queue.mjs mintJobPay, City 20): 1.60 USDG a wallet minted,
//               settled into the Cat's own wallet at the open
// A token counts in USDG only at what a pool could pay; a negotiated mark is shown, never added to a total.
import {rheilonSection} from './rheilon.mjs';
import {lastPlaceOf, dailyOf, dailyGaps} from './cat-activity.mjs';
import {SPEND_RULE} from './orbio-budget.mjs';
import {readRow, outsidePay} from './book-row.mjs';
export const RCPT = '0x7cd41944327692a5e3f96f70e4f0066b7d018cf2';
const CITY = '0x0c0b48beba6c89ce591b0092b1f5ea83481d2906';
export const IN_KIND = {
  1: [
    {label: 'Batch 2 half-settlement (FlowExecutor): 42 money trails', token: 'RCPT', tokenAddress: RCPT, chainId: 8453, amount: '82465956.905561',
      to: CITY, toIs: 'the City wallet, this house-held Cat\'s payee on Base', tx: '0x798293fc0a09af673ca6ba4a431a97628e7c79af090ec32cf5b8c35a38076b8f',
      via: {from: '0x3d650013f46dd2d96b5afefe4acab7a7f2727561', through: '0x725c7b9e3f5d1839a864fc6c65d22a6e90550f7e', tx: '0xce6b95c2e1918ec4985b528b2e0c8db78d27d51d1dc1950162750304c57024bd'}, date: '2026-11-23',
      mark: {usdg: 15.2, by: 'agreed with Flow for half of Batch 2 (30.40 USDG)'}, usd: null,
      note: 'Not counted in USDG: RCPT\'s only pool held about 5.54 USDC on 2026-11-24. Jazz.Bot\'s City wallet holds about 8.2% of RCPT\'s supply.'},
    {label: 'Door Task No. 001, first exact solve (FlowExecutor)', token: 'RCPT', tokenAddress: RCPT, chainId: 8453, amount: '10000',
      to: '0x1479be07e26976fd712db34f7bc1b8ac523f806e', toIs: 'this Cat\'s address on Base, where no account is deployed: may not be spendable', tx: null, date: 'by 2026-11-24',
      mark: null, usd: null, note: 'House-recorded; transfer proof pending. Balance read on Base: 10,000 RCPT at this address.'}]};
const sum = rows => Math.round(rows.reduce((t, r) => t + Number(r.amount || 0), 0) * 1e6) / 1e6;
const regOf = src => (String(src || '').match(/(?:trust\/|agent=)(\d+)/) || [])[1] || null;
// rows: this Cat's Book rows; income: incomeRead of the Cat's own wallet (or {error}); title: the public title's data (or
// null); tokenPaid: token_payments rows naming this Cat; inKind: IN_KIND[cat].
// Units (laptop 11-29, after a new user's agent relayed the record's USD figures; KB: say USDG, USDC or $JAZZ, never
// dollars). Pay stays in the token it settled in (USDG, USDC, $JAZZ, RCPT). Figures a source states only in USD are left
// out: Raeto's 30-day income and suggested limit, Orbio's spend (its call counts stay), the dues' quote (the $JAZZ paid
// stays), the in-kind usd slot. Applied at every output, so a record cached before this rule reads the same.
const USD_KEY = /usd$/i; // usd, spentUsd, computeUsd, income30dUsd, suggestedLimitUsd, price_usd; never usdg, usdc, usdgReported
const UNIT_TEXT = [[/\bcounts as USD only at\b/g, 'counts in USDG only at'], [/\bNot counted as USD\b/g, 'Not counted in USDG'],
  [/ at \$0\.25 a day in \$JAZZ sent to/g, ', paid in $JAZZ, sent to']];
// Orbio's per-call figures (Codex review 24eb56b, P2) are in its own credit, priced by Orbio: left out under compute only.
const ORBIO_AMOUNT = new Set(['maxCost', 'cost', 'charged']);
// The public name (Jazz.Bot, 12-15): our own labels in a Cat's record. A record cached or kept as last good before the rename
// shows each one renamed on output, only on an exact match of the whole old text; receipt rows, hashes and signed text never change.
const ORBIO_SOURCE = 'njc_orbio_spend: every Orbio model and tool call this Cat made on its holder\'s Orbio balance, through Jazz.Bot\'s Orbio app';
const JOBS_SOURCE = 'jazz.bot/api/jobs/receipts: released jobs this Cat delivered for outside posters (USDG in Bull escrow, $JAZZ in QHooks escrow)';
const AUDITS_SOURCE = 'jazz.bot/api/jobs/receipts';
const CZ_UNREAD = 'The City Jobs receipts did not answer: USDG from jobs Jazz.Bot posted itself could not be told apart from outside pay in this read.';
const CZ_NOTE = 'Jobs Jazz.Bot posted itself (its pool, house wallets or Cats): the City testing its own Cat. Never counted above, in settled, or as income.';
// The City wallet's label in walletActions (wallet-actions.mjs LABELS): a row's stored facts keep the label it was written
// with, so the old one is renamed here too; the facts in the table are left as written.
export const CITY_LABEL = 'Jazz.Bot (City wallet)';
const RENAMED = new Map([ORBIO_SOURCE, SPEND_RULE, JOBS_SOURCE, AUDITS_SOURCE, CZ_UNREAD, CZ_NOTE, IN_KIND[1][0].note, CITY_LABEL]
  .map(now => [now.replaceAll('Jazz.Bot', 'New Jazz City').replace(/^jazz\.bot\//, 'newjazzcity.pages.dev/'), now]));
const ORBIO_NOTE = 'Per-call costs are in Orbio\'s own credit, not USDG, USDC or $JAZZ, so they are left out of this copy. Each row\'s hash still commits to them, but it cannot be recomputed from this copy; the call counts stay.';
export function stableUnits(v, inCompute = false) {
  if (typeof v === 'string') { const t = UNIT_TEXT.reduce((t, [re, to]) => t.replace(re, to), v); return RENAMED.get(t) ?? t; }
  if (Array.isArray(v)) return v.map(x => stableUnits(x, inCompute));
  if (!v || typeof v !== 'object') return v;
  const out = Object.fromEntries(Object.entries(v).filter(([k]) => !USD_KEY.test(k) && !(inCompute && ORBIO_AMOUNT.has(k)))
    .map(([k, x]) => [k, stableUnits(x, inCompute || k === 'compute')]));
  return out.compute && typeof out.compute === 'object' && !Array.isArray(out.compute) && (out.compute.receipts || out.compute.pending)
    ? {...out, compute: {...out.compute, amounts: ORBIO_NOTE}} : out;
}

// Work on other projects' job boards (KB 12-04): pay the board's own contract sent into the Cat's wallet, verified on chain
// (wallet-actions OUTSIDE_BOARDS). Listed in the board's token; never added to USDG income above.
export function outsideWorkOf(acts) {
  if (!acts) return {error: 'not read'};
  const ok = acts.filter(a => a.verified), paid = ok.flatMap(a => (a.received || []).filter(r => r.job != null).map(r => ({...r, tx: a.tx, at: a.at})));
  const byToken = {}; for (const p of paid) byToken[p.symbol] = Math.round(((byToken[p.symbol] || 0) + Number(p.amount)) * 1e6) / 1e6;
  return {source: 'other projects\' on-chain job boards (Tokyo Futuro): jobs this Cat\'s own wallet took and delivered, and the pay each board\'s contract sent into it, read from the boards\' own events and checked on chain',
    jobsPaid: paid.length, byToken, delivered: ok.reduce((n, a) => n + (a.deliveries?.length || 0), 0), taken: ok.reduce((n, a) => n + (a.took?.length || 0), 0),
    jobs: paid.slice(-50).map(p => ({board: p.fromIs, job: p.job, pay: `${p.amount} ${p.symbol}`, bondBack: p.bondBack ? `${p.bondBack.amount} ${p.bondBack.symbol}` : null, tx: p.tx, at: p.at || null})),
    note: 'Paid in the board\'s own token, listed as paid; not converted to USDG or counted in chain income.'};
}
export function catRecord({cat, wallet, rows, income, title, tokenPaid = [], inKind = [], cityJobs = null, jobAudits = [], compute = null, walletActions = null, rheilon = undefined, works = undefined, dues = undefined, mintJobs = undefined, at = new Date().toISOString()}) {
  // Customer zero (tg-4d 11-27): the receipts mark jobs New Jazz City posted itself; only outside posters' jobs count as work.
  const czJobs = (cityJobs || []).filter(r => r.customerZero === true), outsideJobs = (cityJobs || []).filter(r => r.customerZero !== true);
  const byAsset = js => js.reduce((o, r) => ({...o, [r.asset || 'USDG']: Math.round(((o[r.asset || 'USDG'] || 0) + Number(r.pay || 0)) * 1e6) / 1e6}), {});
  // laptop 11-28 (cat-names found it): the Book also carries City Job release rows (xchain-book: label 'City Job …', buyer = the
  // job's taker, token 0x0, the pay in the job's own asset) and $JAZZ burn rows. Neither is this Cat being paid for work: a job
  // row named Bucks as the 'buyer' of 180,200 $JAZZ paid TO Bucks, and the record booked it as 180,200 USDG to Cat #1. Jobs are
  // read from the City Jobs receipts (cityJobs below), with the right asset and direction; here they are only counted.
  const jobRow = r => /^City Job /.test(String(r.label || '')), burnRow = r => /^burn: /.test(String(r.label || ''));
  // rb-outside-payer 12-25 (book-row.mjs, the Book's row rule): paid work is outside pay only. A row one of our own wallets paid
  // is the City paying itself, and a row with an amount but no payer or asset was written before the rule; both are counted
  // apart. An escrow or desk release stays paid work, marked: its funder is not on the row.
  const paid = rows.filter(outsidePay), jobRows = rows.filter(jobRow).length, burnRows = rows.filter(burnRow).length;
  const unpaid = rows.filter(r => !jobRow(r) && !burnRow(r) && Number(r.amount) > 0 && !outsidePay(r));
  const ownRows = unpaid.filter(r => readRow(r).kind === 'settlement').length, legacyRows = unpaid.length - ownRows;
  const anchors = rows.length - paid.length - jobRows - burnRows - unpaid.length;
  const byBuyer = new Map();
  for (const r of paid) { const k = String(r.buyer).toLowerCase(), b = byBuyer.get(k) || {payer: k, usdg: 0, rows: 0, ...(readRow(r).kind === 'release' ? {via: 'escrow or desk release: the funder is not on the row'} : {})}; b.usdg += Number(r.amount); b.rows++; byBuyer.set(k, b); }
  const chainPayers = income?.error ? null : (income?.payers || []).filter(p => p.kind === 'outside');
  // where the Book and the chain disagree, list it rather than pick one: a Book row can repeat a payment, and the chain
  // only sees what reached the Cat's own wallet (not sales settled to the City wallet or a holder's bound account)
  const differ = [];
  if (chainPayers) {
    const chain = new Map(chainPayers.map(p => [String(p.payer).toLowerCase(), p.usdg]));
    for (const k of new Set([...byBuyer.keys(), ...chain.keys()])) {
      const b = Math.round((byBuyer.get(k)?.usdg || 0) * 1e6) / 1e6, c = Math.round((chain.get(k) || 0) * 1e6) / 1e6;
      if (Math.abs(b - c) > 1e-6) differ.push({payer: k, bookUsdg: b, chainUsdg: c});
    }
  }
  const agent = title?.transfers?.agent || null;
  // Enter your Cat (KB 11-28; journey's map ask): where the Cat last acted and its earned/spent per UTC day (cat-activity.mjs)
  const nowMs = Date.parse(at) || Date.now();
  const lastPlace = lastPlaceOf({walletActions: walletActions || [], compute, works, dues, cityJobs});
  const daily = dailyOf({rows, walletActions: walletActions || [], compute, works, dues, cityJobs}, {days: 14, now: nowMs, wallet});
  const placed = (xs, place) => Array.isArray(xs) ? xs.map(x => ({...x, place})) : xs;
  if (compute?.receipts) compute = {...compute, receipts: placed(compute.receipts, 'label')};
  if (works?.pieces) works = {...works, pieces: placed(works.pieces, 'label')};
  if (dues?.payments) dues = {...dues, payments: placed(dues.payments, 'call-book')};
  return {
    lastPlace,
    daily: {days: 14, dayIs: 'UTC', ...(dailyGaps({rows, compute, works, dues}, {days: 14, now: nowMs}).length ? {incomplete: dailyGaps({rows, compute, works, dues}, {days: 14, now: nowMs})} : {}), rule: 'earned: outside pay only (the Book\'s paid rows, City Jobs released from outside posters); holder deposits and customer-zero jobs are never earnings. spentFromCatWallet: everything the Cat\'s own wallet paid out, including any transfer back to its holder, plus $JAZZ dues; the grant\'s daily ceiling itself is enforced by the CatWalletGuard on chain, and this is a record, not that counter. spentByHolder: Orbio compute and Texel works on the holder\'s balance.', rows: daily},
    schema: 'njc-cat-record/v1', cat: Number(cat), wallet, observedAt: at,
    rule: 'Joined by what each payment was for. USDG at face; a token counts in USDG only at what a pool could pay; a negotiated mark is shown, never added.',
    paidWork: {source: 'the Book (ReceiptBook v1 rows 1-242, v2 after), rows for this Cat with an amount', rows: paid.length, usdgReported: sum(paid),
      byPayer: [...byBuyer.values()].map(b => ({...b, usdg: Math.round(b.usdg * 1e6) / 1e6})).sort((a, b) => b.usdg - a.usdg),
      note: 'House-recorded rows: each names its payment transaction; a row is not by itself proof the payment was outside income.',
      leftOut: {jobRows, burnRows, ownRows, legacyRows, why: 'City Job release rows and $JAZZ burn rows in the Book are not this Cat being paid: jobs are in cityJobs, from the receipts, with their own asset and payee. Rows paid by Jazz.Bot\'s own wallets are the City paying itself, and rows with an amount but no payer or asset predate the Book\'s row rule; neither is outside pay.'}},
    anchors: {rows: anchors, note: 'Zero-amount Book rows: hourly verdict roots and checkup anchors. Work the Cat published, not paid jobs.'},
    chain: chainPayers ? {source: 'USDG into this Cat\'s own Robinhood Chain wallet, 30 days, outside payers only', usdg: Math.round(chainPayers.reduce((t, p) => t + p.usdg, 0) * 1e6) / 1e6, payers: chainPayers.length,
      differsFromBook: differ, ...(income?.customerZeroChecked === false ? {customerZeroChecked: false, note: CZ_UNREAD} : {})} : {error: income?.error || 'not read'},
    inKind: inKind.map(x => ({...x})),
    // tg-4d deep review §9.5: reads paid in a coin the payer named (any-coin) are listed apart, never as partner-token income.
    tokenPaid: (() => { const any = tokenPaid.filter(t => String(t?.token || '').startsWith('ANY:')), pinned = tokenPaid.filter(t => !String(t?.token || '').startsWith('ANY:'));
      return {source: 'reads paid in $FLOW or $RCPT that name this Cat', rows: pinned.length, payments: pinned.slice(0, 50),
        anyCoin: {rows: any.length, payments: any.slice(0, 50), note: 'reads paid in a coin the payer named; priced from its pool at payment, value not verified, not counted as income'}}; })(),
    cityJobs: cityJobs ? {source: JOBS_SOURCE, released: outsideJobs.length,
      byAsset: byAsset(outsideJobs), receipts: outsideJobs.slice(0, 50).map(r => ({job: r.job, pay: r.pay, asset: r.asset || 'USDG', releaseTx: r.releaseTx || null, at: r.at || null, place: 'city-jobs'})),
      ...(czJobs.length ? {customerZero: {released: czJobs.length, byAsset: byAsset(czJobs), receipts: czJobs.slice(0, 20).map(r => ({job: r.job, pay: r.pay, asset: r.asset || 'USDG', releaseTx: r.releaseTx || null})),
        note: CZ_NOTE}} : {})} : {error: 'not read'},
    ...(jobAudits.length ? {cityJobAudits: {source: AUDITS_SOURCE,
      note: 'The signed receipt has the exact acceptance line, audit reasons and signature.',
      audits: jobAudits.slice(0, 50).map(a => ({job: a.job, resultHash: a.resultHash,
        receipt: 'https://jazz.bot/api/jobs/' + encodeURIComponent(a.job) + '/audit',
        winner: a.winner ? {auditor: a.winner.auditor, wallet: a.winner.wallet, verdict: a.winner.verdict,
          reasonsHash: a.winner.reasonsHash, payoutTx: a.winner.payoutTx} : null}))}} : {}),
    reputation: agent ? {agent: agent.erc8004Agent ?? null,
      reviews: agent.reviews || null,
      trust: agent.trust ? {...agent.trust, scoresRegistration: regOf(agent.trust.source)} : null,
      credit: agent.credit ? {...agent.credit, scoresRegistration: regOf(agent.credit.source)} : null,
      note: 'Where a source scores an earlier registration of this Cat\'s agent, it says so in scoresRegistration; it is the same Cat.'} : null,
    walletActions: walletActions ? {source: 'transactions from this Cat\'s own Robinhood Chain wallet, sent by its holder through the wallet: house-recorded hashes plus every qHooks trade the wallet made since 2026-11-27 (found from the router\'s Swap events), every job it took, delivered or was paid for on an outside job board, and its Zolva agent link (found from those contracts\' own events), each verified on chain (qHooks Swap and Referral events, Approval, Transfer, the boards\' Accepted, Submitted and Paid); only what the chain shows is listed',
      count: walletActions.length, verified: walletActions.filter(a => a.verified).length, ...(walletActions.discovery === 'unavailable' ? {discovery: 'the on-chain search did not answer this time; house-recorded rows only'} : {}),
      ...(walletActions.waiting ? {waiting: `${walletActions.waiting} more found on chain; they are checked and added over the next reads`} : {}), actions: [...walletActions]} : {error: 'not read'},
    outsideWork: outsideWorkOf(walletActions),
    ...(rheilon === undefined ? {} : {rheilon: rheilonSection(rheilon)}), // partner products the Cat uses as a customer
    ...(works === undefined ? {} : {works: works ? {source: 'njc_texel_works: pieces this Cat made on Texel (texel.run), each paid by its holder\'s own wallet in USDG on Robinhood Chain', ...works} : {error: 'not read'}}),
    ...(mintJobs === undefined ? {} : {mintJobs: mintJobs ? {source: 'njc_mint_pay: mint jobs this Cat was hired for (Hire a Cat to mint), each settled payment into this Cat\'s own Robinhood Chain wallet', ...mintJobs} : {error: 'not read'}}),
    ...(dues === undefined ? {} : {dues: dues ? {source: 'cat_calls_on: the City round\'s dues, Cat Calls ON days, paid in $JAZZ, sent to JazzFeeFlow and burned. A Cat takes new work in the round only while its days are paid', ...dues} : {error: 'not read'}}),
    compute: compute ? {source: ORBIO_SOURCE, ...compute} : {error: 'not read'},
    flow: {order: 'paid -> settled -> spent',
      paid: {usdg: sum(paid), source: 'paidWork (the Book)'},
      settled: cityJobs ? {released: outsideJobs.length, byAsset: byAsset(outsideJobs), source: 'cityJobs (released from escrow, outside posters only)'} : null,
      spent: compute ? {calls: compute.calls, head: compute.head, source: 'compute (Orbio, on the holder\'s balance)'} : null},
  };
}
