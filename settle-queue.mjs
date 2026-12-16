// The City settler's queue, the worker's half (demand 12-10; laptop: "we settle our own payments" while the partner facilitator's
// relayer has no gas). A City part the facilitator couldn't settle, for a payment already verified, is queued here; the box's
// settler (jobs/city-settler) submits the buyer's own signed authorization with house v2 paying the gas, after checking it all
// again itself (the payee, the signature, the window, the chain, and for a GPU part that its booking still owes it). The same
// table as the site's (functions/_lib/settle-queue.js) and the box's: one row per payer + nonce.
export const QUEUE_SQL = 'CREATE TABLE IF NOT EXISTS njc_settle_queue(id TEXT PRIMARY KEY, source TEXT NOT NULL, source_id TEXT NOT NULL, role TEXT, payer TEXT NOT NULL, ' +
  'pay_to TEXT NOT NULL, value TEXT NOT NULL, valid_after TEXT NOT NULL, valid_before INTEGER NOT NULL, nonce TEXT NOT NULL, signature TEXT NOT NULL, status TEXT NOT NULL, ' +
  'tx TEXT, why TEXT, gas TEXT, next_at INTEGER, at INTEGER NOT NULL, done_at INTEGER, UNIQUE(payer, nonce))';
const low = v => String(v ?? '').toLowerCase();

const answerColumn = new WeakSet();
async function ensureAnswerColumn(db) {
  if (answerColumn.has(db)) return;
  try { await db.prepare('ALTER TABLE njc_settle_queue ADD COLUMN check_answer TEXT').run(); }
  catch (e) { if (!/duplicate column name: check_answer/i.test(String(e.message))) throw e; }
  answerColumn.add(db);
}

/** Queue one verified authorization for the box (idempotent on payer + nonce). Waits for nothing: the GPU's margin round reads the
 *  chain for it, as it does for one the facilitator settled. */
export async function queueSettle(db, {source, sourceId, role = null, authorization: a, signature, preparedAnswer = null, verifiedBalance = null, now = Date.now()}) {
  if (!db?.prepare) return {unqueued: true};
  await db.prepare(QUEUE_SQL).run();
  const fields = ['id','source','source_id','role','payer','pay_to','value','valid_after','valid_before','nonce','signature','status','at'];
  const values = ['sq_' + crypto.randomUUID(), source, String(sourceId), role, low(a.from), low(a.to), String(a.value),
    String(a.validAfter), Number(a.validBefore), low(a.nonce), String(signature), 'queued', Math.floor(now / 1000)];
  if (preparedAnswer !== null) {
    await ensureAnswerColumn(db);
    fields.push('check_answer');
    values.push(preparedAnswer);
  }
  const placeholders = fields.map(() => '?').join(',');
  let select = 'VALUES (' + placeholders + ')';
  if (verifiedBalance !== null) {
    // Reserve this payer's unsettled USDG in the same write that accepts the
    // answer. Cap only the comparison at SQLite's maximum signed integer.
    const remaining = BigInt(verifiedBalance) - BigInt(a.value);
    const maxInt = 9223372036854775807n;
    select = 'SELECT ' + placeholders + " WHERE (SELECT COALESCE(SUM(CAST(value AS INTEGER)), 0) FROM njc_settle_queue WHERE payer=? AND status IN ('queued','sending','sent')) <= CAST(? AS INTEGER)";
    values.push(low(a.from), String(remaining > maxInt ? maxInt : remaining));
  }
  const r = await db.prepare('INSERT OR IGNORE INTO njc_settle_queue (' + fields.join(',') + ') ' + select).bind(...values).run();
  return {queued: (r?.meta?.changes ?? r?.changes) === 1};
}

// ---- what the chain says about one payment (head 3: review-2 + shell P3s on fc4caa28) ----
const USDG = '0x5fc5360d0400a0fd4f2af552add042d716f1d168', AUTH_USED = '0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5',
  TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', LOG_BLOCKS = 20_000;
const word = a => '0x' + low(a).slice(2).padStart(64, '0');
/** rpc([[method, params], …]) → results. {unused} when USDG says the authorization was never used; {paid, tx} when it was, by a
 *  transaction that moved exactly its value from the payer to the payee; else {unknown} (a read gap, or used some other way). */
export async function paymentOnChain(rpc, a) {
  try {
    const [state] = await rpc([['eth_call', [{to: USDG, data: '0xe94a0102' + word(a.from).slice(2) + low(a.nonce).slice(2)}, 'latest']]]);
    if (!/^0x[0-9a-fA-F]{64}$/.test(String(state))) return {unknown: true};
    if (BigInt(state) === 0n) return {unused: true};
    const [head] = await rpc([['eth_blockNumber', []]]), from = '0x' + Math.max(0, Number(BigInt(head)) - LOG_BLOCKS).toString(16);
    const [logs] = await rpc([['eth_getLogs', [{address: USDG, topics: [AUTH_USED, word(a.from), low(a.nonce)], fromBlock: from, toBlock: head}]]]);
    const tx = Array.isArray(logs) && logs.length === 1 ? low(logs[0].transactionHash) : null;
    if (!/^0x[0-9a-f]{64}$/.test(String(tx))) return {unknown: true};
    const [rc] = await rpc([['eth_getTransactionReceipt', [tx]]]);
    const paid = rc?.status === '0x1' && (rc.logs || []).some(l => low(l.address) === USDG && l.topics?.[0] === TRANSFER && low(l.topics[1]) === word(a.from) && low(l.topics[2]) === word(a.to) && BigInt(l.data) === BigInt(a.value));
    return paid ? {paid: true, tx} : {unknown: true};
  } catch { return {unknown: true}; }
}

// ---- a paid tool's own payment (head 2): queued, then waited for, bounded (the request answers with the box's transaction) ----
/** The City's own payees: a paid tool's payment goes to the settler only when it pays one of these (the box checks the same). */
export const CITY_PAYEES = Object.freeze(new Set(['0x0c0b48beba6c89ce591b0092b1f5ea83481d2906', '0x7fe58713770d6fa2999bc7bcd9255e7a4556b09b', '0x338363c90595b8a35539c5f232108cb4090f0d8e']));
/** The facilitator couldn't settle it (its relayer out of gas, no answer, an unnamed failure), as against its refusal of the payment. */
export const REFUSAL = /insufficient|expired|invalid|nonce|already|used|signature|valid_?before|valid_?after|amount|mismatch|unsupported/i;
export const facilitatorDown = st => !st || (st.success !== true && !REFUSAL.test(String(st.errorReason || '')));
export const WAIT_MS = 25_000, POLL_MS = 1_500, TAKEN_WAIT_MS = 20_000;

/** Queue it, then wait for the box: {tx} settled or sent; {used}; {refused}; {abandoned} (never sent: given up in the same step
 *  that checks it was not taken); {unknown} (the box took it and its transaction isn't read yet: the chain decides). The same
 *  payment again puts an abandoned row back while its window is open. */
export async function selfSettle(db, {source, sourceId, role = null, authorization: a, signature, preparedAnswer = null}, {requireNew = false, waitMs = WAIT_MS, pollMs = POLL_MS, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms))} = {}) {
  if (!db?.prepare) return {unqueued: true};
  const inserted = await queueSettle(db, {source, sourceId, role, authorization: a, signature, preparedAnswer, now: now()});
  if (requireNew && !inserted.queued) return {conflict: true};
  await db.prepare("UPDATE njc_settle_queue SET status='queued', next_at=NULL, done_at=NULL WHERE payer=? AND nonce=? AND status='abandoned' AND valid_before>?")
    .bind(low(a.from), low(a.nonce), Math.floor(now() / 1000) + 60).run();
  const read = () => db.prepare('SELECT status, tx, why FROM njc_settle_queue WHERE payer=? AND nonce=?').bind(low(a.from), low(a.nonce)).first();
  // {tx} only once the box read its receipt as settled; sent is still the box's (it may revert or drop), waited for
  const answer = r => (r?.status === 'settled' && /^0x[0-9a-f]{64}$/i.test(String(r.tx)) ? {tx: low(r.tx)} : r?.status === 'used' ? {used: true}
    : ['refused', 'lapsed'].includes(r?.status) ? {refused: String(r.why || 'refused')} : r?.status === 'abandoned' ? {abandoned: true} : null);
  if (!waitMs) return {queued: true};
  for (const end = now() + waitMs; now() < end;) { await sleep(pollMs); const x = answer(await read()); if (x) return x; }
  const gaveUp = await db.prepare("UPDATE njc_settle_queue SET status='abandoned', done_at=? WHERE payer=? AND nonce=? AND status='queued'").bind(Math.floor(now() / 1000), low(a.from), low(a.nonce)).run();
  if ((gaveUp?.meta?.changes ?? gaveUp?.changes) === 1) return {abandoned: true};
  for (const end = now() + TAKEN_WAIT_MS; now() < end;) { const x = answer(await read()); if (x) return x; await sleep(pollMs); }
  return {unknown: true};
}
